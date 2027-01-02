// Whether this browser showed a board when somebody last used it, so that the first script (early.ts) may
// ask for the board and its code before anybody knows whether there is still a session, and the page is dark from
// the start where the board is: right nearly always, and a wrong guess costs a download that is not needed or one
// that starts a moment later, never more.

const STORAGE_KEY = 'board-shown';

/** What showed: the board of an account, or one that is not asked for before the page knows more (a wall's, one without accounts). */
type Shown = 'account' | 'other';

/** What is kept: `account` or `other`, and `light` or `dark` after it for a board that is always so; empty where nothing is. */
function kept(): string[] {
  try {
    return window.localStorage.getItem(STORAGE_KEY)?.split(' ') ?? [];
  } catch {
    return [];
  }
}

export function boardShownLast(): Shown | null {
  const [shown] = kept();
  return shown === undefined ? null : shown === 'account' ? 'account' : 'other';
}

/** Whether that board is always light or always dark, for the page before the board is here; null where it follows the system. */
export function modeShownLast(): 'light' | 'dark' | null {
  const mode = kept()[1];
  return mode === 'light' || mode === 'dark' ? mode : null;
}

/** Kept once a board is here, taken away (null) on the sign-in page. */
export function keepBoardShown(shown: Shown | null, mode: 'light' | 'dark' | 'auto' = 'auto'): void {
  try {
    if (shown) window.localStorage.setItem(STORAGE_KEY, mode === 'auto' ? shown : `${shown} ${mode}`);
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
