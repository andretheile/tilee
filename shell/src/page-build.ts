// Whether this page is the build the hub serves. The hub writes the id of the build into the page it
// serves (`<meta name="page-build">`) and says the id it serves now on each event stream when the
// page connects (hub/src/page-build.ts). When the two differ, the hub was updated while this page was
// open: what the page sends may no longer be what the hub expects. The page then shows a notice that
// asks for a reload, also in every open modal dialog (PageBuildNotice), and reloads by itself when
// the tab comes back into view and nothing would be lost.

const own = document.querySelector<HTMLMetaElement>('meta[name="page-build"]')?.content ?? '';

let outdated = false;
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
  if (outdated || id === own) return;
  outdated = true;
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

// The one reload the page makes by itself: a tab that comes back into view, with no dialog open and
// nothing typed or unsent anywhere in it. Everything else waits for the person's "Reload".
document.addEventListener('visibilitychange', () => {
  if (!outdated || document.visibilityState !== 'visible') return;
  if (document.querySelector('dialog[open]') || somethingTyped()) return;
  for (const waits of holds) if (waits()) return;
  window.location.reload();
});
