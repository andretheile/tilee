// Where everything stands, and how the person changes it by hand: a single change, as from a tile's menu, or several while
// they arrange the board or their public page (use-arrange-grid.tsx).

import { useCallback, useEffect, useRef, useState } from 'react';
import { withNames } from './folders.ts';
import { waitsForWake } from '../parts/edits.ts';
import { kept, useKept, type BoardResponse } from '../server/index.ts';
import { isFolder, parseWidgetRef, type PinnedEntry, type PinnedTile } from '../shared/index.ts';
import { closeFolder, folderOfPath } from '../parts/sheet.ts';
import { backToOwnOrder, saveLayout, savePageLayout, useLayoutOnItsWay, usePageLayoutOnItsWay } from './arrangement.ts';
import { defaultPageOrder, reachesPage } from './page-order.ts';
import { useStagedLayout } from './use-staged-layout.ts';

/** What is being arranged: the board, or the page's own arrangement. */
type ArrangeTarget = 'board' | 'page';

const shares = kept('GET /api/shares');

/** `?arrange=page` and `?arrange=board`, from links on the page and in the settings; read once, then dropped. */
function takeAsked(): ArrangeTarget | null {
  const asked = new URLSearchParams(window.location.search).get('arrange');
  if (asked !== 'page' && asked !== 'board') return null;
  window.history.replaceState(null, '', window.location.pathname);
  return asked;
}

interface Options {
  board: BoardResponse;
  /** It is the person's own board, which they can arrange. */
  can: boolean;
  /** The server has public pages. */
  pages: boolean;
  narrow: boolean;
  titleOf: (tile: string) => string;
}

export interface Arrangement {
  /** Everything that stands there, with the changes that are not sent yet. */
  layout: PinnedEntry[];
  /** The person arranges it. */
  on: boolean;
  target: ArrangeTarget;
  /** What they arrange is their public page. */
  ofPage: boolean;
  start: () => void;
  stop: () => void;
  switchTo: (target: ArrangeTarget) => void;
  /** A change made while arranging; `said` is what a screen reader hears of it. */
  change: (next: PinnedEntry[], said: string) => void;
  /** A change made at any time: while arranging, it is one more of those. Null changes nothing. */
  place: (next: PinnedEntry[] | null, said: string) => void;
  said: string;
  say: (words: string) => void;
  /** The last change waits for the workspace's wake. */
  waits: boolean;
  /** The tiles that can be on the public page. */
  pageTiles: () => string[];
  /** Has the public page follow the board again; undefined while it does. */
  followBoard: (() => void) | undefined;
}

export function useArrangement({ board, can, pages, narrow, titleOf }: Options): Arrangement {
  const [asked] = useState(() => {
    const taken = takeAsked();
    return pages || taken !== 'page' ? taken : null;
  });
  const [on, setOn] = useState(asked !== null);
  const [target, setTarget] = useState<ArrangeTarget>(asked ?? 'board');
  const [said, say] = useState('');
  const audiences = useKept(shares, on).value;
  const { pinned, page } = board.board;
  const ofPage = on && target === 'page';
  const staged = useStagedLayout(ofPage ? (page?.pinned ?? defaultPageOrder(pinned, audiences)) : pinned, (next) =>
    target === 'page' ? savePageLayout(next.filter((entry): entry is PinnedTile => !isFolder(entry))) : saveLayout(next),
  );
  const layout = on ? staged.layout : pinned;

  // Arranging by hand ends today's order (the arranging routine's) once it changed the board: the person took over. Arrange
  // itself shows and changes the person's own order.
  const changed = useRef(false);
  const today = useRef(board.arranged);
  today.current = board.arranged;
  const stop = useCallback(() => {
    staged.flush();
    setOn(false);
    if (changed.current && today.current) void backToOwnOrder().catch(() => {});
    changed.current = false;
  }, [staged]);
  useEffect(() => {
    if (on && !can) stop();
  }, [on, can, stop]);

  const switchTo = (next: ArrangeTarget) => {
    staged.flush();
    setTarget(next);
    if (next === 'page' && folderOfPath(window.location.pathname)) closeFolder();
  };
  // The page's own arrangement is the wide grid's: on a narrow screen arranging is the board's.
  useEffect(() => {
    if (narrow && target === 'page') switchTo('board');
    // switchTo is made anew at each render and does the same each time.
  }, [narrow, target]);

  // A folder whose cover tile left keeps the name it had: the check reads no folder without either.
  const named = (next: PinnedEntry[]) => withNames(layout, next, titleOf);
  const change = (next: PinnedEntry[], words: string) => {
    if (!ofPage && JSON.stringify(next) !== JSON.stringify(layout)) changed.current = true;
    staged.stage(named(next));
    say(words);
  };
  const place = (next: PinnedEntry[] | null, words: string) => {
    if (!next) return;
    if (on) return change(next, words);
    void saveLayout(named(next));
    say(words);
  };

  const layoutOnItsWay = useLayoutOnItsWay();
  const pageOnItsWay = usePageLayoutOnItsWay();
  return {
    layout,
    on,
    target,
    ofPage,
    start: () => setOn(true),
    stop,
    switchTo,
    change,
    place,
    said,
    say,
    waits: waitsForWake(ofPage ? pageOnItsWay : layoutOnItsWay, board.workspace),
    pageTiles: () => Object.keys(board.widgets).filter((tile) => !parseWidgetRef(tile) && reachesPage(audiences, tile)),
    followBoard:
      page &&
      (() => {
        // What waits goes first, so that the page's own arrangement ends last.
        staged.flush();
        void savePageLayout(null);
      }),
  };
}
