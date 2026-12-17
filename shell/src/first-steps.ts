// What this browser keeps of the First steps card (components/FirstSteps.tsx), per account: that the
// person hid it, or that the account was past the first steps once ('done'); and, under a key of its
// own, that the person skipped the first step, the tiles. Kept in the browser only,
// never sent to the hub. The key holds a hash of the handle (marks.ts), so that the storage names nobody.

import { accountMark } from './marks.ts';

export type FirstStepsMark = 'hidden' | 'done';

/** The key of an account's mark. */
export function firstStepsKey(handle: string): string {
  return `tilee.first-steps:${accountMark(handle)}`;
}

/** The account's mark in this browser, or null. */
export function firstStepsMark(handle: string): FirstStepsMark | null {
  try {
    const kept = window.localStorage.getItem(firstStepsKey(handle));
    return kept === 'hidden' || kept === 'done' ? kept : null;
  } catch {
    // No storage: nothing is kept, and the card shows while steps are open.
    return null;
  }
}

/** Keeps the account's mark, or takes it away (null). */
export function keepFirstStepsMark(handle: string, mark: FirstStepsMark | null): void {
  try {
    if (mark === null) window.localStorage.removeItem(firstStepsKey(handle));
    else window.localStorage.setItem(firstStepsKey(handle), mark);
  } catch {
    // No storage: the mark holds for this page only.
  }
}

/** The key of an account's skip of the first step, the tiles (components/SuggestTiles.tsx). */
export function firstTilesKey(handle: string): string {
  return `tilee.first-tiles:${accountMark(handle)}`;
}

/** Whether the person skipped the first step in this browser. */
export function firstTilesSkipped(handle: string): boolean {
  try {
    return window.localStorage.getItem(firstTilesKey(handle)) === 'skipped';
  } catch {
    return false;
  }
}

/** Keeps the skip of the first step in this browser. */
export function keepFirstTilesSkipped(handle: string): void {
  try {
    window.localStorage.setItem(firstTilesKey(handle), 'skipped');
  } catch {
    // No storage: the skip holds for this page only.
  }
}
