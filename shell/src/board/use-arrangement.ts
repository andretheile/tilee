// Where everything stands, and how the person changes it by hand: a single change, as from a tile's menu, or several while
// they arrange the board or their public page (use-arrange-grid.tsx).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSameLayout, withNames } from './folders.ts';
import { t } from '../i18n/index.ts';
import { waitsForWake } from '../parts/edits.ts';
import { kept, useKept, type BoardResponse } from '../server/index.ts';
import { isFolder, parseWidgetRef, type PinnedEntry, type PinnedTile } from '../shared/index.ts';
import { closeFolder, folderOfPath } from '../parts/sheet.ts';
import { backToOwnOrder, saveLayout, savePageLayout, useLayoutOnItsWay, usePageLayoutOnItsWay } from './arrangement.ts';
import { defaultPageOrder, reachesPage } from './page-order.ts';
import { withoutGaps } from './stack.ts';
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

/** One change made while arranging. */
interface Step {
  before: readonly PinnedEntry[];
  after: readonly PinnedEntry[];
  /** The public page followed the board until then. */
  followed: boolean;
}

interface Options {
  board: BoardResponse;
  /** It is the person's own board, which they can arrange. */
  can: boolean;
  /** The server has public pages. */
  pages: boolean;
  narrow: boolean;
  /** The board stands in one column, on a narrow screen or in a look that is a list. */
  inColumn: boolean;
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
  /** Takes back the last change made while arranging; undefined when there is none, or something else changed the board since. */
  undo: (() => void) | undefined;
  said: string;
  say: (words: string) => void;
  /** The last change waits for the workspace's wake. */
  waits: boolean;
  /** The tiles that can be on the public page. */
  pageTiles: () => string[];
  /** Has the public page follow the board again; undefined while it does. */
  followBoard: (() => void) | undefined;
}

export function useArrangement({ board, can, pages, narrow, inColumn, titleOf }: Options): Arrangement {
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
  const stands = on ? staged.layout : pinned;
  // The wide grid has no gaps, whatever left one: a tile that the builder removed, or a board from before the grid closed
  // them by itself. One column keeps the order that the places say as they are, until the wide grid is changed.
  const wide = ofPage || !inColumn;
  const layout = useMemo(() => (wide ? withoutGaps(stands) : stands), [wide, stands]);

  // What the person changed since they began to arrange, or chose what they arrange: the way back, one change after the other.
  const [steps, setSteps] = useState<readonly Step[]>([]);
  // Arranging by hand ends today's order (the arranging routine's) once it changed the board: the person took over. Arrange
  // itself shows and changes the person's own order.
  const changes = useRef(0);
  const today = useRef(board.arranged);
  today.current = board.arranged;
  const stop = useCallback(() => {
    staged.flush();
    setOn(false);
    setSteps([]);
    if (changes.current > 0 && today.current) void backToOwnOrder().catch(() => {});
    changes.current = 0;
  }, [staged]);
  useEffect(() => {
    if (on && !can) stop();
  }, [on, can, stop]);

  const switchTo = (next: ArrangeTarget) => {
    staged.flush();
    setSteps([]);
    setTarget(next);
    if (next === 'page' && folderOfPath(window.location.pathname)) closeFolder();
  };
  // The page's own arrangement is the wide grid's: on a narrow screen arranging is the board's.
  useEffect(() => {
    if (narrow && target === 'page') switchTo('board');
    // switchTo is made anew at each render and does the same each time.
  }, [narrow, target]);

  const followBoard = () => {
    // What waits goes first, so that the page's own arrangement ends last.
    staged.flush();
    void savePageLayout(null);
  };

  // A folder whose cover tile left keeps the name it had: the check reads no folder without either.
  const whole = (next: PinnedEntry[]) => {
    const named = withNames(layout, next, titleOf);
    return wide ? withoutGaps(named) : named;
  };
  const change = (next: PinnedEntry[], words: string) => {
    const after = whole(next);
    say(words);
    if (isSameLayout(after, layout)) return;
    if (!ofPage) changes.current++;
    setSteps([...steps, { before: layout, after, followed: ofPage && !page }]);
    staged.stage(after);
  };
  const place = (next: PinnedEntry[] | null, words: string) => {
    if (!next) return;
    if (on) return change(next, words);
    void saveLayout(whole(next));
    say(words);
  };
  const last = steps.at(-1);
  const undo = (step: Step) => {
    setSteps(steps.slice(0, -1));
    if (!ofPage) changes.current--;
    if (step.followed) followBoard();
    else staged.stage([...step.before]);
    say(t('The last change is undone.'));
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
    undo: on && last && isSameLayout(layout, last.after) ? () => undo(last) : undefined,
    said,
    say,
    waits: waitsForWake(ofPage ? pageOnItsWay : layoutOnItsWay, board.workspace),
    pageTiles: () => Object.keys(board.widgets).filter((tile) => !parseWidgetRef(tile) && reachesPage(audiences, tile)),
    followBoard: page && followBoard,
  };
}
