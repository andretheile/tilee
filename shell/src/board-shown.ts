// Whether this browser showed a board when somebody last used it, so that the first script (early.ts) may
// ask for the board's code before anybody knows whether there is still a session: right nearly always, and
// a wrong guess costs a download that is not needed or one that starts a moment later, never more.

const STORAGE_KEY = 'board-shown';

export function boardShownLast(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/** Kept once a board is here, taken away on the sign-in page. */
export function keepBoardShown(shown: boolean): void {
  try {
    if (shown) window.localStorage.setItem(STORAGE_KEY, '1');
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // This browser keeps nothing: the board's code is asked for when the board answers.
  }
}
