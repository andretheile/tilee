// What this browser keeps of the First steps card (FirstSteps.tsx), per account: that the
// person hid it, or that the account was past the first steps once ('done'); and, under keys of their
// own, that the person skipped the first step, the tiles, and whether the second, the look, is still to
// be asked. Kept in the browser only, never sent to the hub. The keys hold a hash of the handle
// (parts/account-mark.ts), so that the storage names nobody.

import { accountMark } from '../../parts/account-mark.ts';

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

/** The key of an account's skip of the first step, the tiles (gallery/SuggestTiles.tsx). */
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

/**
 * The question about the look (components/ChooseLook.tsx) in this browser: `open` from the moment the
 * card has shown a new board's first step here, `answered` once the person took a look or skipped it.
 * Without a mark nobody asks: a board from before the question, or one begun in another browser.
 */
export type FirstLookMark = 'open' | 'answered';

/** The key of an account's question about the look. */
export function firstLookKey(handle: string): string {
  return `tilee.first-look:${accountMark(handle)}`;
}

/** The mark of the question about the look in this browser, or null. */
export function firstLookMark(handle: string): FirstLookMark | null {
  try {
    const kept = window.localStorage.getItem(firstLookKey(handle));
    return kept === 'open' || kept === 'answered' ? kept : null;
  } catch {
    return null;
  }
}

/** Keeps the mark of the question about the look in this browser. */
export function keepFirstLookMark(handle: string, mark: FirstLookMark): void {
  try {
    window.localStorage.setItem(firstLookKey(handle), mark);
  } catch {
    // No storage: the mark holds for this page only.
  }
}
