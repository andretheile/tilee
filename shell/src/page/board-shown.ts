// Whether this browser showed a board when somebody last used it, so that the first script (early.ts) may
// ask for the board and its code before anybody knows whether there is still a session: right nearly always,
// and a wrong guess costs a download that is not needed or one that starts a moment later, never more.

const STORAGE_KEY = 'board-shown';

/** What showed: the board of an account, or one that is not asked for before the page knows more (a wall's, one without accounts). */
type Shown = 'account' | 'other';

export function boardShownLast(): Shown | null {
  try {
    const kept = window.localStorage.getItem(STORAGE_KEY);
    return kept === null ? null : kept === 'account' ? 'account' : 'other';
  } catch {
    return null;
  }
}

/** Kept once a board is here, taken away (null) on the sign-in page. */
export function keepBoardShown(shown: Shown | null): void {
  try {
    if (shown) window.localStorage.setItem(STORAGE_KEY, shown);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // This browser keeps nothing: the board's code is asked for when the board answers.
  }
}

/**
 * What nothing of an account's board shows without, as the page itself asks for it: the board, which begins a visit
 * (board/visits.ts), and whether the first visit is over (entry/first-visit/visit.ts).
 */
const FIRST = ['/api/board?visit=1', '/api/onboarding'];

const asked = new Map<string, Promise<Response>>();

/** Asks for both while the page's own code is still on its way. */
export function askFirst(): void {
  for (const address of FIRST) {
    const answer = fetch(address, { headers: { Accept: 'application/json' } });
    // Where this fails the page asks again (reach.ts).
    answer.catch(() => {});
    asked.set(address, answer);
  }
}

/** The answer that is on its way from `address` already, for whoever asks there first. */
export function askedFirst(address: string): Promise<Response> | null {
  const answer = asked.get(address) ?? null;
  asked.delete(address);
  return answer;
}

/** Nobody is to have what was for somebody who is signed out. */
export const forgetFirst = (): void => asked.clear();
