// Whether this page is the build the hub serves. The hub writes the id of the build into the page it
// serves (`<meta name="page-build">`) and says the id it serves now on each event stream when the
// page connects (hub/src/page-build.ts). When the two differ, the hub was updated while this page was
// open: what the page sends may no longer be what the hub expects. The page then shows a notice that
// asks for a reload, also in every open modal dialog (PageBuildNotice), and reloads by itself when
// the tab comes back into view and nothing would be lost. A wall (wall.ts), whose tab never leaves the
// view and which shows no notice, reloads by itself once nobody touches it (reloadWall).

const own = document.querySelector<HTMLMetaElement>('meta[name="page-build"]')?.content ?? '';

let outdated = false;
/** The id the hub serves now, as it said last. */
let served = own;
const listeners = new Set<() => void>();
/** What the parts of the page that keep something unsent say about it (the chat, a pending edit). */
const holds = new Set<() => boolean>();

/** For useSyncExternalStore: true once the hub said it serves another build than this page. */
export const pageOutdated = (): boolean => outdated;

export function subscribePageBuild(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The id the hub said on an event stream (its `build` event). */
export function heardPageBuild(id: string): void {
  served = id;
  if (outdated || id === own) return;
  outdated = true;
  wallWaitsUntil = Date.now() + Math.random() * WALL_SPREAD_MS;
  for (const listener of [...listeners]) listener();
}

/** Registers what tells whether something of the page waits unsent; a reload by itself waits for it. */
export function holdReload(waits: () => boolean): () => void {
  holds.add(waits);
  return () => {
    holds.delete(waits);
  };
}

const TEXT_INPUTS = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** A field of the page holds text: something typed may wait to be sent. */
function somethingTyped(): boolean {
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
    // A field that is disabled for now (the chat while the workspace is away) keeps what was typed;
    // one that is read-only shows something to copy.
    if (field.readOnly) continue;
    if (field instanceof HTMLInputElement && !TEXT_INPUTS.has(field.getAttribute('type') ?? '')) continue;
    if (field.value.trim() !== '') return true;
  }
  return false;
}

/** A reload would lose something: a dialog is open (the wall's black night is none), or something is typed or unsent. */
function wouldLose(): boolean {
  if (document.querySelector('dialog[open]:not(.wall-night)') || somethingTyped()) return true;
  for (const waits of holds) if (waits()) return true;
  return false;
}

// The one reload the page makes by itself: a tab that comes back into view, with no dialog open and
// nothing typed or unsent anywhere in it. Everything else waits for the person's "Reload".
document.addEventListener('visibilitychange', () => {
  if (outdated && document.visibilityState === 'visible' && !wouldLose()) window.location.reload();
});

// --- On a wall ------------------------------------------------------------------------------------

/** The screens of a server wait up to this long, each its own time, so that they do not all come at once. */
const WALL_SPREAD_MS = 10 * 60_000;
/** How long nobody has touched the wall before it reloads. */
const WALL_UNTOUCHED_MS = 5 * 60_000;
/** After an answer that is not the new page, it asks again this much later. */
const WALL_AGAIN_MS = 10 * 60_000;
/** The build this tab reloaded for already: it reloads for each one once, so never in a circle. */
const RELOADED_KEY = 'board-wall-reloaded';

let wallWaitsUntil = 0;

/**
 * The wall's own reload (components/Wall.tsx asks every half minute): only when the hub really hands
 * out the new page now. Loaded while the hub is away, the browser would show its own error page, and
 * nothing would ever bring the board back.
 */
export async function reloadWall(untouchedFor: number): Promise<void> {
  if (!outdated || Date.now() < wallWaitsUntil || untouchedFor < WALL_UNTOUCHED_MS || wouldLose()) return;
  wallWaitsUntil = Date.now() + WALL_AGAIN_MS;
  try {
    if (sessionStorage.getItem(RELOADED_KEY) === served) return;
    const answer = await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    const page = new DOMParser().parseFromString(await answer.text(), 'text/html');
    const build = page.querySelector<HTMLMetaElement>('meta[name="page-build"]')?.content;
    if (!answer.ok || build !== served || build === own || wouldLose()) return;
    sessionStorage.setItem(RELOADED_KEY, build);
  } catch {
    // No answer, or a browser that cannot keep what it reloaded for: no reload by itself.
    return;
  }
  window.location.reload();
}
