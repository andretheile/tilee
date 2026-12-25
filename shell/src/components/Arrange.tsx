// Arrange mode: the owner moves and resizes the tiles of the pinned grid by hand, with the pointer or the
// keyboard. Taking a tile off the board is in the tile's own menu, and adding one under the bar's "+"
// (AddTile.tsx); only the page's own arrangement, whose tiles have neither, is filled and emptied here. A layer over each tile takes the pointer, so
// a widget's frame never sees it; moves and sizes snap to the grid; a tile placed onto others pushes
// them down; tiles are at least 2 by 1. Each finished change is sent as the whole pinned list, a
// moment after the last one, and shows at once (client.saveLayout). On a narrow screen the tiles stand
// in one column, in the phone's own order (phoneOrder): there arranging moves them up and down in it
// (Board.tsx, PhoneMoves), and the grid's places stay as they are.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { closeGaps, GRID_COLUMNS, GRID_ROW_HEIGHT, hasPinnedWidget, isFolder, parseWidgetRef, type BoardResponse, type PinnedEntry } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { describePlace, firstFree, fit, place, type Rect } from '../layout.ts';
import { withoutTile } from '../folders.ts';
import { CheckIcon, PlusIcon, RemoveIcon, ResizeIcon } from './icons.tsx';
import { WithHint } from './Hint.tsx';
import { WaitingForWorkspace } from './Waking.tsx';
import { shownTitle } from '../tile-names.ts';

const NARROW = '(max-width: 720px)';
/** A finished change waits this long for the next before it is sent. */
const SEND_AFTER_MS = 450;

function subscribeNarrow(callback: () => void): () => void {
  const media = window.matchMedia(NARROW);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

/** Whether the screen is narrow: the grid stands in one column there, in the phone's order. */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches);
}

/**
 * The layout while arranging: changes show at once and are sent a moment after the last one, so
 * that a run of arrow keys becomes one edit. Leaving arrange mode sends what is waiting.
 */
export function useStagedLayout(pinned: PinnedEntry[], save: (layout: PinnedEntry[]) => Promise<void>) {
  const [staged, setStaged] = useState<PinnedEntry[] | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const waiting = useRef<PinnedEntry[] | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const send = useCallback(() => {
    window.clearTimeout(timer.current);
    const layout = waiting.current;
    waiting.current = null;
    if (!layout) return;
    // saveLayout shows the layout before it awaits anything, so the board does not flicker back.
    void saveRef.current(layout);
    setStaged(null);
  }, []);
  const stage = useCallback(
    (layout: PinnedEntry[]) => {
      waiting.current = layout;
      setStaged(layout);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(send, SEND_AFTER_MS);
    },
    [send],
  );
  useEffect(() => () => send(), [send]);
  return { layout: staged ?? pinned, stage, flush: send };
}

/** What is being arranged: the board, or the page's own arrangement. */
export type ArrangeTarget = 'board' | 'page';

interface ArrangeBarProps {
  board: BoardResponse;
  layout: PinnedEntry[];
  /** The name of the folder being arranged; null on the board and the page. */
  folderName?: string | null;
  /** The workspace takes the arrangement now, also by waking for it (canReach). */
  online: boolean;
  /** The arrangement sent last waits for the workspace's wake. */
  waiting?: boolean;
  announcement: string;
  /** Puts a widget on the page, from the tray. */
  onAdd: (name: string) => void;
  onDone: () => void;
  target: ArrangeTarget;
  /** Switches between the board and the page; absent where there is no page to arrange. */
  onTarget?: (target: ArrangeTarget) => void;
  /** The widgets that can be on the page: the user's own with an audience that reaches it. */
  pageWidgets?: string[];
  /** The page has its own arrangement: go back to the board's order. */
  onFollowBoard?: () => void;
  /** Takes the layout being arranged with its gaps closed, as every other change of it. */
  onCloseGaps: (layout: PinnedEntry[], said: string) => void;
  /** A narrow screen: the column's order is arranged, and nothing of the grid (no gaps to close). */
  narrow?: boolean;
  /** The look shows the board as a list (looks.ts, `list`), whose order is the same column's. */
  list?: boolean;
  /** On a narrow screen, the board stood in today's order when arranging began: the note says that today's order ends. */
  dayOrderEnds?: boolean;
  /** The look shows the day over the first tiles (looks.ts, `dayColumns`); arranging shows them where they are. */
  dayCovers?: boolean;
}

/** What arrange mode is, Close gaps and Done; for the page, the tray of the widgets that are not on it. */
export function ArrangeBar({ board, layout, folderName = null, online, waiting = false, announcement, onAdd, onDone, target, onTarget, pageWidgets = [], onFollowBoard, onCloseGaps, narrow = false, list = false, dayOrderEnds = false, dayCovers = false }: ArrangeBarProps) {
  const onPage = target === 'page';
  // The height of what stays in view, for what the keyboard's focus scrolls to (styles.css): the whole
  // bar under the board's own, or on a narrow screen its first row, which holds Done.
  const section = useRef<HTMLElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = narrow ? head.current : section.current;
    const root = document.documentElement;
    if (!el) return;
    const observer = new ResizeObserver(() => root.style.setProperty('--arrange-bar', `${el.getBoundingClientRect().height}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--arrange-bar');
    };
  }, [narrow]);
  // Every tile up as far as it goes, in its columns and at its size (closeGaps, as on the page).
  const closed = closeGaps(layout);
  const moving = closed.filter((entry, index) => entry !== layout[index]).length;
  const off = !onPage
    ? []
    : Object.entries(board.widgets)
        .filter(([name]) => !parseWidgetRef(name) && !hasPinnedWidget(layout, name) && pageWidgets.includes(name))
        .sort(([, a], [, b]) => shownTitle(a.manifest).localeCompare(shownTitle(b.manifest)));
  const what = onPage ? t('Arranging the page') : folderName ? t('Arranging the folder “{folder}”', { folder: folderName }) : t('Arranging the board');
  const choice = onTarget && !folderName && (
    <div className="segmented arrange-switch" role="radiogroup" aria-label={t('What to arrange')}>
      {(['board', 'page'] as const).map((value) => (
        <label key={value}>
          <input type="radio" name="arrange-target" checked={target === value} onChange={() => onTarget(value)} />
          <span>{value === 'board' ? t('Board') : t('Page')}</span>
        </label>
      ))}
    </div>
  );
  const how = onPage ? (
    t("Each visitor sees the tiles they may see, in this order; the others are taken out and the rest moves up. Who sees what stays in each tile's share dialog.")
  ) : narrow ? (
    list
      ? t('The arrows move a tile up or down. The list and narrow screens such as a phone have this order; the places other looks show on a wide screen stay as they are.')
      : t('The arrows move a tile up or down. This order is for narrow screens such as a phone; the board on a wide screen stays as it is.')
  ) : folderName ? (
    t('Drag a tile to move it, its corner to resize it.')
  ) : (
    <>
      <span className="arrange-hint-pointer">
        {t('Drag a tile to move it, its corner to resize it. With the keyboard: arrow keys move the focused tile, Shift and the arrow keys resize it.')}
      </span>
      {/* On a touch screen (styles.css): a swipe scrolls, so a tile is held first. */}
      <span className="arrange-hint-touch">{t('Hold a tile a moment, then drag it to move it; drag its corner to resize it.')}</span>
      {dayCovers && <> {t('In this look the day stands at the top left. What it covers moves down.')}</>}
    </>
  );
  const follow = onPage && onFollowBoard && (
    <button type="button" className="button" onClick={onFollowBoard} title={t("The page shows your board's order again")}>
      {t("Use the board's order")}
    </button>
  );
  return (
    <section className="arrange-bar" ref={section} data-narrow={narrow ? '' : undefined} aria-label={onPage ? t('Arranging the page') : t('Arranging the board')}>
      <div className="arrange-head" ref={head}>
        {!narrow && choice}
        <div className="arrange-lead">
          <WithHint about={what} hint={how}>
            <strong>{what}</strong>
          </WithHint>
        </div>
        {!narrow && follow}
        {!narrow && (
          <button
            type="button"
            className="button arrange-close-gaps"
            disabled={moving === 0}
            title={moving === 0 ? t('There is no gap to close') : t('Moves every tile up as far as it goes; columns and sizes stay as they are')}
            onClick={() => onCloseGaps(closed, t('{n} tile moved up.|{n} tiles moved up.', { n: moving }))}
          >
            {t('Close gaps')}
          </button>
        )}
        <button type="button" className="button button-primary" onClick={onDone}>
          <CheckIcon size={13} />
          {t('Done')}
        </button>
      </div>
      {/* On a narrow screen only the row above stays in view (styles.css). */}
      {narrow && (choice || follow || dayOrderEnds) && (
        <div className="arrange-how">
          {choice}
          {dayOrderEnds && <p>{t('You are changing your own order; today’s order ends.')}</p>}
          {follow}
        </div>
      )}
      {!online && (
        <p className="arrange-offline" role="status">
          {t('Your AI is offline: changes wait here and are not saved until it is back.')}
        </p>
      )}
      {online && waiting && <WaitingForWorkspace />}
      {onPage && (
        <div className="arrange-tray" aria-label={t('Tiles not on the page')}>
          <span className="arrange-tray-label">{t('Not on the page')}</span>
          {off.length === 0 ? (
            <span className="arrange-tray-empty">{pageWidgets.length === 0 ? t('None of your tiles is shared yet.') : t('Every shared tile is on the page.')}</span>
          ) : (
            <ul className="arrange-tray-list">
              {off.map(([name, info]) => (
                <li key={name}>
                  <button type="button" className="button button-small arrange-put" onClick={() => onAdd(name)} aria-label={t('Put {title} on the page', { title: shownTitle(info.manifest) })}>
                    <PlusIcon size={12} />
                    {shownTitle(info.manifest)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
  );
}

/** Puts a widget back on the board, or on the page, at the first free place, at its own size. */
export function withWidget(board: BoardResponse, layout: PinnedEntry[], name: string): PinnedEntry[] {
  const size = board.widgets[name]?.manifest.size ?? { w: 4, h: 3 };
  return [...layout, { widget: name, ...firstFree(layout, size) }];
}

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
  const cellStyle = (index: number, entry: PinnedEntry): Record<string, string | number | undefined> => {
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
