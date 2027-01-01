import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Ornament, useLook } from '../look/index.ts';
import { t } from '../i18n/index.ts';
import { movedOnPhone } from './layout.ts';
import type { TileMenuEntry } from '../parts/TileMenuPopover.tsx';
import { dueTokens, folderName, folderTokens, isFolder, lineTokens, phoneOrder, type PinnedEntry, type PinnedFolder } from '../shared/index.ts';
import { boardTitle, MenuPlace, Tile, useQuiet } from '../tile/index.ts';
import { tileProps, type Drawn } from './drawn.ts';
import { FolderCover, phoneCover } from './FolderCover.tsx';
import { useGridPlaces, type DayInGrid } from './grid-places.ts';
import { PhoneMoves } from './PhoneMoves.tsx';
import type { ListShown } from './said-today.ts';
import { dayOrder } from './stack.ts';
import { keyed, useStandingOrder } from './standing-order.ts';
import { useArrangeGrid } from './use-arrange-grid.tsx';

interface GridProps {
  entries: PinnedEntry[];
  drawn: Drawn;
  /** What the grid is, for a screen reader: the board's tiles, or the folder's name. */
  label: string;
  /** The folder whose page this grid is; null on the board. */
  folder: string | null;
  arranging: boolean;
  /** Arranging takes tiles off here too: on the page, whose tiles have no menu that does. */
  removes: boolean;
  /** Which of an entry's tiles are new on the board: their cell is marked. */
  newOf: (entry: PinnedEntry) => string | undefined;
  /** The entries stand in one column, in the phone's order, and arranging is that order's. */
  inColumn: boolean;
  /** The board is a list (looks.ts, `list`): which entries stand open, the others being one line each; null for a grid, and while arranging. */
  list: ListShown | null;
  /** The tile whose sheet is open: its line in a list is marked. */
  opened: string | null;
  /** Today's order of the board's entries: the column's (dayOrder) and the wide grid's places (dayPlaces); null for the person's own. */
  dayKeys?: readonly string[] | null;
  /** Today as the grid's first tile, this many columns wide, in a look that has it so. */
  day?: { columns: number; part: (at: DayInGrid) => ReactNode } | null;
  /** The tiles a look colours for what is due today. */
  due?: ReadonlySet<string>;
  onArrange: (layout: PinnedEntry[], said: string) => void;
  /** A tile's commands about where it stands, by the folder whose page it is on. */
  placesOf: (tile: string, folder: string | null) => TileMenuEntry[];
  /** A folder's own menu, for its cover; a folder's page has no folders. */
  folderMenu?: (folder: PinnedFolder) => ReactNode;
  /** Arranging the board: the entry at `index` was let go over folder `key`'s cover. */
  onInto?: (index: number, key: string) => void;
  /** Where tiles collapse to their bar: the control greyed offline, and the person's choice. */
  collapse: { online: boolean; onChange: (tile: string, collapsed: boolean | null) => void } | null;
}

const NO_TILES: ReadonlySet<string> = new Set();

/** The board's tiles and folders at their places, or a folder's tiles on its page. */
export function Grid({ entries, drawn, label, folder, arranging, removes, newOf, inColumn, list, opened, dayKeys = null, day = null, due = NO_TILES, onArrange, placesOf, folderMenu, onInto, collapse }: GridProps) {
  const { titleOf, tokens } = drawn;
  const nameOf = (entry: PinnedEntry) => (isFolder(entry) ? folderName(entry, titleOf) : titleOf(entry.widget));
  // The same grid and cells in arrange mode, so that no widget frame reloads. In one column nothing is
  // dragged on the grid: the column is ordered with buttons (PhoneMoves).
  const arrange = useArrangeGrid({ enabled: arranging && !inColumn, removes, layout: entries, titleOf: nameOf, onChange: onArrange, onInto });
  const { shown, gridRef } = arrange;
  const moveOnPhone = usePhoneMoves(gridRef, entries, nameOf, onArrange);
  // One column has the phone's order, or today's while there is one.
  const column = dayKeys && !arranging ? dayOrder(shown, dayKeys) : phoneOrder(shown);
  // A tile collapsed to its bar: the person's choice, else while its page says it is empty; never while
  // arranging, where every tile shows its full size on the wide grid and every entry is its bar in the
  // phone's column (board.css), and never a folder on the board (its cover is one).
  const quiet = useQuiet();
  const collapsing = arranging ? null : collapse;
  const isCollapsed = (entry: PinnedEntry) => collapsing !== null && !isFolder(entry) && (entry.collapsed ?? quiet(entry.widget));
  const { mosaic } = useLook(tokens);
  const places = useGridPlaces({ entries: shown, narrow: inColumn, column, dayColumns: day?.columns ?? null, dayKeys, open: list?.open ?? null, mosaic: mosaic !== undefined, arranging, isCollapsed });
  const { placed, stacked, inList } = places;
  const lookOf = useMemo(() => ({ due: dueTokens(tokens) ?? tokens, folder: folderTokens(tokens), line: lineTokens(tokens) }), [tokens]);

  const inColumnAt = (entry: PinnedEntry) => inList?.get(entry)?.at ?? column.indexOf(entry);
  // By place: down the column, or on the wide grid row by row.
  const entriesKeyed = keyed(shown);
  const byPlace = entriesKeyed
    .map(({ key, entry, order }) => ({ key, column: inColumnAt(entry), at: placed[order] ?? entry }))
    .sort((a, b) => (inColumn ? a.column - b.column : a.at.y - b.at.y || a.at.x - b.at.x));
  const turn = useStandingOrder(byPlace.map(({ key }) => key));
  const standing = [...entriesKeyed].sort((a, b) => turn(a.key) - turn(b.key));

  /** The page's words on an entry's line, where the tile has no form of one line: what it says in Today, or a folder's tiles; undefined for one that is open, or in a grid. */
  const lineOf = (entry: PinnedEntry): string | undefined => {
    if (!list || inList?.get(entry)?.open !== false) return undefined;
    return isFolder(entry) ? phoneCover(entry).map((tile) => titleOf(tile.widget)).join(', ') : list.words.get(entry.widget)?.text || t('Open');
  };
  const cell = (entry: PinnedEntry, line: string | undefined, isDue: boolean, collapsed: boolean) => {
    if (isFolder(entry)) return <FolderCover folder={entry} name={nameOf(entry)} drawn={drawn} tokens={line === undefined ? lookOf.folder : lookOf.line} menu={folderMenu?.(entry)} line={line} />;
    const { widget } = entry;
    return (
      <Tile
        {...tileProps(drawn, widget)}
        tokens={line !== undefined ? lookOf.line : isDue ? lookOf.due : tokens}
        line={line}
        zone="pinned"
        folder={folder}
        places={placesOf(widget, folder)}
        // A choice that is what the tile is by itself is none: it follows its page again.
        collapse={collapsing ? { collapsed, disabled: !collapsing.online, onToggle: () => collapsing.onChange(widget, !collapsed === quiet(widget) ? null : !collapsed) } : undefined}
      />
    );
  };
  return (
    <section className="zone zone-pinned" aria-label={label}>
      <div className="grid" ref={gridRef} data-list={list ? '' : undefined} data-stacked={stacked ? '' : undefined} data-arranging={arranging ? '' : undefined} data-narrow={inColumn ? '' : undefined}>
        {places.day && day?.part(places.day)}
        {standing.map(({ key, entry, order }) => {
          const at = inColumnAt(entry);
          const style = { ...arrange.cellStyle(order, placed[order] ?? entry), ...inList?.get(entry)?.style, '--order': at, ...stacked?.[order] } as CSSProperties;
          const collapsed = isCollapsed(entry);
          const isDue = !isFolder(entry) && due.has(entry.widget);
          const line = lineOf(entry);
          return (
            <div
              className="cell"
              key={key}
              style={style}
              data-moving={arrange.isMoving(order) ? '' : undefined}
              data-folder={isFolder(entry) ? entry.folder : undefined}
              data-collapsed={collapsed ? '' : undefined}
              data-due={isDue ? '' : undefined}
              data-line={line === undefined ? undefined : ''}
              data-opened={line !== undefined && !isFolder(entry) && entry.widget === opened ? '' : undefined}
              data-drop={arrange.dropOn(order)}
              data-new={newOf(entry)}
            >
              <MenuOver shown={arranging && !inColumn && !removes} layer={arrange.layer(order, entry)}>
                {cell(entry, line, isDue, collapsed)}
              </MenuOver>
              {arranging && inColumn && <PhoneMoves entryKey={key} title={nameOf(entry)} folder={isFolder(entry)} first={at === 0} last={at === column.length - 1} onMove={(by) => moveOnPhone(order, key, by)} />}
            </div>
          );
        })}
        {places.free.map(({ x, y, w, h }) => {
          const style = { gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` };
          const key = `open:${x}:${y}`;
          return w > 1 ? <Ornament key={key} mosaic={mosaic} name={boardTitle(drawn.board.board.title)} x={x} y={y} columns={w} rows={h} style={style} /> : <div key={key} className="open-place" aria-hidden="true" style={style} />;
        })}
        {arrange.target}
      </div>
    </section>
  );
}

/** An entry under the layer it is dragged by, while the grid is arranged; `shown`: its menu is over that layer. */
function MenuOver({ shown, layer, children }: { shown: boolean; layer: ReactNode; children: ReactNode }) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  return (
    <>
      <MenuPlace value={shown ? place : null}>{children}</MenuPlace>
      {layer}
      {shown && <div className="arrange-menu" ref={setPlace} />}
    </>
  );
}

/** Moves an entry of the column up or down; the focus stays with it. */
function usePhoneMoves(gridRef: { readonly current: HTMLElement | null }, entries: readonly PinnedEntry[], nameOf: (entry: PinnedEntry) => string, onArrange: GridProps['onArrange']) {
  const [moved, setMoved] = useState<{ key: string; by: -1 | 1 } | null>(null);
  useEffect(() => {
    if (!moved) return;
    setMoved(null);
    const controls = gridRef.current?.querySelector<HTMLElement>(`.arrange-phone[data-key="${CSS.escape(moved.key)}"]`);
    // The same direction while there is one; at the column's end, the other.
    const button = controls?.querySelector<HTMLElement>(`[data-by="${moved.by}"]`) ?? controls?.querySelector<HTMLElement>('[data-by]');
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  }, [moved, gridRef]);
  return (index: number, key: string, by: -1 | 1) => {
    const next = movedOnPhone(entries, index, by);
    const entry = entries[index];
    if (!next || !entry) return;
    setMoved({ key, by });
    onArrange(next, t('{title}: place {n} of {count}.', { title: nameOf(entry), n: phoneOrder(next).indexOf(next[index]!) + 1, count: next.length }));
  };
}
