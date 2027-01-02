// On a slow device (lite.ts) and on a wall (wall.ts) a tile's page runs only while its tile is in view
// or close to it. Every tile is a page of its own, with its own script and layout, and all of them live
// in one process: a board of twenty tiles costs an old tablet all its memory and minutes of its
// processor for what nobody sees. Elsewhere every tile of the board runs all the time, as before.
//
// A page that does not run says no lines for Today, and those count also while nobody looks at the tile:
// they stand at the top of the board, and may go to the person's phone. So where somebody hears them
// (heardUnseen of data-source.ts: on a wall, which has no Today, only those for the phone), the pages
// out of view take turns, one at a time and some seconds each: soon after the board has loaded, when
// their data changed, and every half hour, which is how often the gallery's tiles look at the day
// themselves.
//
// What a person began in a tile is only in its page until the tile stores it. So a page somebody has
// used stays, on a wall until they have surely gone (`held`).

import { useLayoutEffect, useState, type RefObject } from 'react';
import { lite } from '../parts/lite.ts';
import { wall } from '../parts/wall.ts';

/** Whether this browser runs only the tiles in view. */
const sparing = (lite || wall) && typeof IntersectionObserver !== 'undefined';

/** How close to the window a tile is loaded, so that it is on its way when it comes into view. */
const MARGIN = '120px 0px';
/** How long a page goes on after its tile left the view: scrolling down and up again loads nothing twice. */
const LINGER_MS = 20_000;
/** When the first of the tiles out of view takes its turn: those in view have loaded then. */
const FIRST_TURN_MS = 10_000;
/** How long a turn is: for the page to load, get its data and say its lines, on an old tablet too. */
const TURN_MS = 10_000;
/** A page out of view has a turn this long after its last one. */
const TURN_AGAIN_MS = 30 * 60_000;

/** How long a page somebody was in stays out of view too: in lite its person comes back to it, a wall's passer-by does not. */
const KEPT_MS = wall ? 10 * 60_000 : Infinity;

/** Whether a page somebody was last in at `at` (usedAt of focus-guard.ts) may still hold what they began. */
export const keptSince = (at: number): boolean => performance.now() - at < KEPT_MS;

/** A page out of view: `run` starts its turn and ends it; `heard`: whether anybody hears what it says now. */
interface Turn {
  run: (on: boolean) => void;
  heard: () => boolean;
}

/** The pages out of view, with when each one's next turn is due (performance.now). */
const due = new Map<Turn, number>();
let having: Turn | null = null;
let timer: number | undefined;

/** Has the timer wait for the next turn; during one it waits for that one's end, which asks again. */
function follow(): void {
  if (having) return;
  window.clearTimeout(timer);
  if (due.size === 0) return;
  const [next, at] = [...due].reduce((first, one) => (one[1] < first[1] ? one : first));
  timer = window.setTimeout(() => {
    due.delete(next);
    if (!next.heard()) {
      due.set(next, performance.now() + TURN_AGAIN_MS);
      return follow();
    }
    having = next;
    next.run(true);
    timer = window.setTimeout(() => {
      having = null;
      due.set(next, performance.now() + TURN_AGAIN_MS);
      next.run(false);
      follow();
    }, TURN_MS);
  }, Math.max(0, at - performance.now()));
}

/** `turn` is due `ms` from now, or earlier if it was already. */
function dueIn(turn: Turn, ms: number): void {
  if (having === turn) return;
  due.set(turn, Math.min(due.get(turn) ?? Infinity, performance.now() + ms));
  follow();
}

/** `turn` is in view, or gone from the page: it needs none. */
function leaveTurns(turn: Turn): void {
  due.delete(turn);
  if (having === turn) having = null;
  follow();
}

interface Running {
  /** Not spared: the one tile that is shown opened. Fixed for the frame's life. */
  always: boolean;
  /** Whether the page must stay for now, though its tile is out of view. */
  held: RefObject<(() => boolean) | null>;
  /** Whether anybody hears what the page says out of view. */
  heard: () => boolean;
  /** Tells of each change of the tile's data, until what it returns is called. */
  changes: (changed: () => void) => () => void;
}

/**
 * Whether a tile's page is to run now. `place` is what stands in the page's place until it does; the
 * tile around it is what has to be in view, since a collapsed tile shows no place at all.
 */
export function useRunsInView(place: RefObject<HTMLElement | null>, { always, held, heard, changes }: Running): boolean {
  const [spared] = useState(sparing && !always);
  const [inView, setInView] = useState(!spared);
  const [turn, setTurn] = useState(false);
  useLayoutEffect(() => {
    const tile = place.current?.closest('.tile') ?? place.current?.parentElement;
    if (!spared || !tile) return;
    const mine: Turn = { run: setTurn, heard };
    let near = false;
    let leaving: number | undefined;
    const leave = () => {
      leaving = window.setTimeout(() => {
        if (held.current?.()) return leave();
        near = false;
        setInView(false);
        dueIn(mine, TURN_AGAIN_MS);
      }, LINGER_MS);
    };
    const observer = new IntersectionObserver(
      (records) => {
        window.clearTimeout(leaving);
        if (records.at(-1)?.isIntersecting) {
          near = true;
          leaveTurns(mine);
          setTurn(false);
          setInView(true);
        } else if (near) leave();
        else dueIn(mine, FIRST_TURN_MS);
      },
      { rootMargin: MARGIN },
    );
    observer.observe(tile);
    const stop = changes(() => !near && dueIn(mine, 0));
    return () => {
      observer.disconnect();
      window.clearTimeout(leaving);
      stop();
      leaveTurns(mine);
      setTurn(false);
      setInView(false);
    };
    // Fixed for the frame's life, as its tile is (WidgetFrame.tsx).
  }, [spared]);
  return inView || turn;
}
