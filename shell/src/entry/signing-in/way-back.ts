// The way back to the plain chat, for whoever signs in there through another service: that lands on `/`, like every such
// sign-in, and the board's page then goes on to the chat, once.

const KEY = 'tilee.back-to-chat';
/** As long as the hub waits for such a sign-in. */
const WAITS_MS = 10 * 60_000;
const CHAT = /^\/chat(?:\/[A-Za-z0-9_-]{1,40})?$/;

/** The person leaves this page to sign in. */
export function keepWayBack(): void {
  const path = window.location.pathname;
  try {
    if (CHAT.test(path)) window.sessionStorage.setItem(KEY, `${Date.now()} ${path}`);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage may be blocked: they are on their board then, which has a link to the chat.
  }
}

/** Where a person who just signed in came from, told once; null when that is nowhere else. */
export function takeWayBack(): string | null {
  try {
    const [at, path] = (window.sessionStorage.getItem(KEY) ?? '').split(' ');
    window.sessionStorage.removeItem(KEY);
    return path && CHAT.test(path) && Date.now() - Number(at) <= WAITS_MS ? path : null;
  } catch {
    return null;
  }
}
