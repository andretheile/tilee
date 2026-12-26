// Which tiles are new on the board: the ones that came onto it while the page was open, by whatever way (the gallery, the
// builder, Shared with me, another device). The board marks them until the person has seen them for some seconds. It goes
// to the one the person has just added: it scrolls there and puts the keyboard's focus on it. For a tile that came by
// another way while the board was in view nothing scrolls.

import { useEffect, useRef } from 'react';
import { store } from '../parts/store.ts';
import { whenSignedOut } from '../server/index.ts';
import { allPinnedWidgets, folderOf, hasPinnedWidget, isFolder, type BoardResponse, type PinnedEntry } from '../shared/index.ts';
import { showWhenThere } from '../show-place.ts';
import { whenBoardCame } from './loaded.ts';

/** How long a new tile stays marked once it is on the screen. */
const MARK_MS = 8000;
/** How long the board waits for a tile it is to show. */
const COMES_MS = 10_000;

/** What of a board says which tiles are new. */
type Holds = Pick<BoardResponse, 'mode' | 'view'> & { user: string | null; board: { pinned: readonly PinnedEntry[] } };

/**
 * The tiles that are new on `board`: the `known` ones still on it, and those `before` did not have. A
 * tile that moved into a folder or out of one is not new. Another account's board, or the published one
 * beside the draft, is no board to compare with: nothing is new on it.
 */
export function tilesNewOnBoard(before: Holds | null, board: Holds, known: readonly string[]): readonly string[] {
  if (board.mode !== 'server' || !before || before.user !== board.user || (before.view ?? 'draft') !== 'draft' || (board.view ?? 'draft') !== 'draft') return [];
  const came = allPinnedWidgets(board.board.pinned).filter((widget) => !known.includes(widget) && !hasPinnedWidget(before.board.pinned, widget));
  const still = known.filter((widget) => hasPinnedWidget(board.board.pinned, widget));
  return came.length === 0 && still.length === known.length ? known : [...still, ...came];
}

/** The tiles that are marked as new, in the order they came. */
const newTiles = store<readonly string[]>([]);
/** The tile the board is to go to as soon as it stands there. */
const toShow = store<string | null>(null);
let waits: number | undefined;

whenBoardCame(({ board, before }) => newTiles.set(tilesNewOnBoard(before, board, newTiles.get())));
whenSignedOut(() => {
  window.clearTimeout(waits);
  newTiles.set([]);
  toShow.set(null);
});

/**
 * Has the board go to a tile that has just come onto it, and mark it, as soon as it stands there. The page that asks goes
 * to the board itself. A tile that takes too long is let go: the page is not to move long after the press.
 */
export function showTile(tile: string): void {
  window.clearTimeout(waits);
  newTiles.set([...newTiles.get().filter((name) => name !== tile), tile]);
  toShow.set(tile);
  waits = window.setTimeout(() => shown(tile), COMES_MS);
}

/** The board has gone to it, or is not to go there any more. */
function shown(tile: string): void {
  if (toShow.get() === tile) toShow.set(null);
}

const seen = (tiles: readonly string[]): void => newTiles.set(newTiles.get().filter((name) => !tiles.includes(name)));

interface Options {
  layout: readonly PinnedEntry[];
  /** The key of the folder whose page is open. */
  folder: string | null;
  /** The person's own board is in view, with nothing of the page over it, and is not being arranged. */
  active: boolean;
  /** Something else of the page has the keyboard's focus as the board opens, such as the chat with a text to send. */
  focusElsewhere: boolean;
  /** The person asked for something else on the board as it opens: it does not go to a tile that came before. */
  shownElsewhere: boolean;
}

/** Which of an entry's tiles are new, for its cell's `data-new`; undefined for none. */
export function useNewTiles({ layout, folder, active, focusElsewhere, shownElsewhere }: Options): (entry: PinnedEntry) => string | undefined {
  const news = newTiles.use();
  const tile = toShow.use();
  const elsewhere = useRef({ focus: focusElsewhere, place: shownElsewhere });
  // Back on the board after a tile was added elsewhere (the gallery, Shared with me): to the one added last.
  useEffect(() => {
    if (elsewhere.current.place) return;
    const last = newTiles.get().at(-1);
    if (active && last !== undefined && toShow.get() === null) showTile(last);
    // Once, as the board comes into view.
  }, []);

  const there = active && tile !== null && hasPinnedWidget(layout, tile);
  useEffect(() => {
    if (!there || tile === null) return;
    const inside = folderOf(layout, tile)?.folder ?? null;
    // In a folder that is not open: its cover.
    const cover = inside !== null && inside !== folder;
    showWhenThere(`.zone-pinned ${cover ? `.cell[data-folder="${inside}"] > .tile` : `.tile[data-widget="${CSS.escape(tile)}"]`}`, { focus: !elsewhere.current.focus });
    elsewhere.current.focus = false;
    shown(tile);
  }, [there, tile]);

  // It is still on its way, and the person does something else meanwhile: the page stays where they are.
  const awaited = active && !there ? tile : null;
  useEffect(() => {
    if (awaited === null) return;
    const busy = () => shown(awaited);
    const events = ['pointerdown', 'keydown', 'wheel'] as const;
    for (const name of events) window.addEventListener(name, busy, { capture: true, passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, busy, { capture: true });
    };
  }, [awaited]);

  const here = active ? news.filter((name) => hasPinnedWidget(layout, name)) : [];
  const known = here.join(' ');
  useEffect(() => {
    if (known === '') return;
    const timers = new Map<Element, number>();
    const observer = new IntersectionObserver((changes) => {
      for (const { target, isIntersecting } of changes) {
        if (!isIntersecting || timers.has(target)) continue;
        timers.set(target, window.setTimeout(() => seen((target as HTMLElement).dataset.new?.split(' ') ?? []), MARK_MS));
      }
    });
    for (const cell of document.querySelectorAll('.cell[data-new]')) observer.observe(cell);
    return () => {
      observer.disconnect();
      for (const timer of timers.values()) window.clearTimeout(timer);
    };
  }, [known, folder]);

  return (entry) => {
    const names = (isFolder(entry) ? allPinnedWidgets([entry]) : [entry.widget]).filter((widget) => here.includes(widget));
    return names.length > 0 ? names.join(' ') : undefined;
  };
}
