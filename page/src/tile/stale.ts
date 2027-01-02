// When a frame hears of its data again after an answer that was `stale: true`, as its workspace could not be asked.
//
// It hears it (`again`: the SDK calls its onData handlers with what it has) once the workspace may answer anew: on the
// account's own page when its runner is connected again, and, when the answer after that is stale again (a runner is
// connected before its database answers), every 2 minutes; elsewhere, where the page does not know when the workspace is
// back (another person's widget, a page, a public link), every 2 minutes from the stale answer on. At most 10 times in all
// (the reconnect's is the first), and then not until something changes: an answer that is not stale, or new data.

import type { QueryAnswer } from '../server/index.ts';

const STALE_AGAIN_MS = 2 * 60_000;
const STALE_AGAIN_MOST = 10;

export interface StaleClock {
  /** The frame's last answer: `stale` marks it; one that is not stale, or an error (503, 504…: null), does not. */
  answered: (answer: QueryAnswer | null) => void;
  /** New data is something that changed: the count begins anew. */
  changed: () => void;
  stop: () => void;
}

/**
 * `runner` calls back with whether the workspace's runner is connected, each time that changes, and is null where the page
 * does not know it (DataSource.whenWorkspaceBack); `tell` lets the frame hear of its data again.
 */
export function staleClock(runner: (changed: (online: boolean) => void) => (() => void) | null, tell: () => void): StaleClock {
  let stale = false;
  let told = 0;
  let timer: number | undefined;
  /** The account's own page: the runner has been connected again since the frame was told "stale". */
  let afterBack = false;
  const rest = () => {
    window.clearTimeout(timer);
    timer = undefined;
  };
  const back = runner((online) => {
    rest();
    // The runner went away again: no more tries until it is back; then they begin anew.
    if (!online) {
      afterBack = false;
      return;
    }
    if (!stale) return;
    afterBack = true;
    told = 1;
    tell();
  });
  const later = () => {
    // The account's own page asks again on its clock only after the runner came back.
    if ((back && !afterBack) || timer !== undefined || !stale || told >= STALE_AGAIN_MOST) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!stale || told >= STALE_AGAIN_MOST) return;
      told += 1;
      tell();
      later();
    }, STALE_AGAIN_MS);
  };
  return {
    answered: (answer) => {
      if (answer?.stale === true) {
        stale = true;
        later();
        return;
      }
      stale = false;
      afterBack = false;
      if (answer) told = 0;
      rest();
    },
    changed: () => {
      told = 0;
    },
    stop: () => {
      back?.();
      window.clearTimeout(timer);
    },
  };
}
