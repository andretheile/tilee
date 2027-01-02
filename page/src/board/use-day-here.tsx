// The day on the board: Today over the tiles or as the first of them, today's order of the tiles, and which of them stand
// open or are coloured by what is due.

import type { ReactNode } from 'react';
import type { BoardResponse } from '../server/index.ts';
import { dueTokens, phoneOrder, type ThemeTokens } from '../shared/index.ts';
import { wall } from '../parts/wall.ts';
import { ArrangedLine } from './ArrangedLine.tsx';
import type { DayInGrid } from './grid-places.ts';
import type { LineAway } from './list.ts';
import { useDueTiles, useOpenInList } from './said-today.ts';
import { dayOrder } from './stack.ts';
import type { Here } from './use-here.ts';

/** Where Today stands on the board, and what it is told of it there. */
interface TodayAt {
  board: BoardResponse;
  tokens: ThemeTokens;
  titleOf: (tile: string) => string;
  /** The line about whose order the tiles stand in, in a look whose headline is Today's. */
  arranged: ReactNode;
  grid: DayInGrid | null;
  /** The tiles that stand open beside a list. */
  open: ReadonlySet<string> | null;
}

/** Draws Today, over the tiles or as the grid's first. */
export type DrawToday = (at: TodayAt) => ReactNode;

/** Over the lines of a list the day has one column of lines, as in a narrow tile. */
const LIST_DAY_COLUMNS = 4;

export type DayHere = ReturnType<typeof useDayHere>;

/** `linesAway`: the lines the person put away or finished in Today a moment ago. */
export function useDayHere({ board, tokens, titleOf, look, own, published, listed, arrangement, folder }: Here, today: DrawToday, linesAway: readonly LineAway[]) {
  const { layout, on: arranging } = arrangement;
  // Today's order of the board, sent by the routine that arranges it: on the owner's own board (the
  // hub gives it to no other view), in the phone's column and on the wide grid, never while arranging.
  const order = board.arranged && own && !arranging ? board.arranged : null;
  const line = !wall && order && <ArrangedLine arranged={order} />;
  // In a list, what the tiles say in Today, and which of them stand open: the board's, or the open folder's.
  const inOrder = folder ? phoneOrder(folder.subTiles) : order ? dayOrder(layout, order.order) : phoneOrder(layout);
  const list = useOpenInList({ on: listed && !arranging, order: inOrder, place: folder?.folder ?? '', board, linesAway });
  const due = useDueTiles(board, linesAway, dueTokens(tokens) !== null && own && !arranging);
  // Today: on the board itself, never while arranging nor in the published view. A look may have it as the first tile of the
  // grid, and may have it head the board, with the line about the order.
  const shows = !folder && !arranging && !published && !wall;
  const columns = shows && layout.length > 0 ? (look.dayColumns ?? (look.list ? LIST_DAY_COLUMNS : null)) : null;
  const draw = (grid: DayInGrid | null) => today({ board, tokens, titleOf, arranged: look.today ? line : null, grid, open: list?.tiles ?? null });
  return {
    /** The entries' keys in today's order; null for the person's own. */
    keys: order?.order ?? null,
    list,
    /** A list's entries as they follow each other. */
    inOrder,
    due,
    /** Over the tiles: Today, and the line about their order where Today does not have it. */
    over: (
      <>
        {shows && columns === null && draw(null)}
        {!look.today && line}
      </>
    ),
    /** As the first tile of the grid. */
    inGrid: columns === null ? null : { columns, part: draw },
  };
}
