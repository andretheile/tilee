// When a visit of the board begins: as the page opens, and once it shows again after some minutes out of sight or after the
// computer's sleep. What others changed since the last one is news then. A wall (wall.ts) has no visits, as nobody comes to it.

import { whenMissed, whenSignedOut } from '../server/index.ts';
import { wall } from '../parts/wall.ts';
import { beginVisit, board, loadBoard } from './loaded.ts';

/** Out of sight for this long, the page begins a new visit when it shows again. */
const AWAY_MS = 10 * 60 * 1000;
const LOOK_MS = 60 * 1000;

/** Since when nobody sees the page; null while somebody may. */
let hiddenSince: number | null = null;
/** When this page last ran, by a look each minute: a gap is the computer's sleep, which no page is told of. */
let ranAt = 0;

/** Whether the computer slept for long since the last look; then the next board begins a visit. */
function sleptLong(): boolean {
  const now = Date.now();
  const slept = !wall && now - ranAt >= AWAY_MS;
  ranAt = now;
  if (slept) beginVisit();
  return slept;
}

function shownOrHidden(): void {
  if (document.visibilityState !== 'visible') {
    hiddenSince ??= Date.now();
    return;
  }
  const away = hiddenSince === null ? 0 : Date.now() - hiddenSince;
  hiddenSince = null;
  if (wall || away < AWAY_MS) return;
  beginVisit();
  if (board.get()) void loadBoard();
}

/** Has the page's visits begin, until what this answers is called. */
export function countVisits(): () => void {
  ranAt = Date.now();
  hiddenSince = document.visibilityState === 'visible' ? null : ranAt;
  const look = window.setInterval(() => {
    if (sleptLong() && board.get()) void loadBoard();
  }, LOOK_MS);
  document.addEventListener('visibilitychange', shownOrHidden);
  return () => {
    window.clearInterval(look);
    document.removeEventListener('visibilitychange', shownOrHidden);
  };
}

if (!wall) {
  beginVisit();
  // So does whoever signs in next.
  whenSignedOut(beginVisit);
}
// After a gap in the live news the board may be another one. The stream is back before the next look at the clock, and the
// board that comes now begins the visit.
whenMissed(() => {
  sleptLong();
  void loadBoard();
});
