// The parts of the page that load on their own: the board and what a session needs (App.tsx, BoardApp.tsx),
// an open chat's conversation (chat/ChatPanel.tsx), the help, the operator's texts, the German catalog
// (i18n/de.ts) and the help's texts (i18n/help/). Their files are named by their contents' hashes, so a page that stays open
// while the hub is updated asks for a name that is gone. The hub answers that with a plain 404
// (crates/web/src/build.rs), never with the page's HTML, and the import fails.
//
// What a failed load then does: it is not kept as failed, so that the next try asks again; and the
// page learns whether the hub serves another build now (page-build.ts), which puts the notice for
// an outdated page on the screen, signed in or not. A failure for any other reason (the network
// was gone for a moment) shows no notice; the person tries again.

/** The id of the build the hub serves now, as the page's own document says it; null when it cannot be told. */
async function servedBuild(): Promise<string | null> {
  try {
    const res = await fetch('/', { cache: 'no-store', headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return /<meta name="page-build" content="([^"]+)"/.exec(await res.text())?.[1] ?? null;
  } catch {
    return null;
  }
}

const hearers = new Set<(id: string) => void>();

/** Tells `hear` the id of the hub's build whenever a load failed and the hub serves one (main.tsx hands it to page-build.ts). */
export function whenBuildServed(hear: (id: string) => void): void {
  hearers.add(hear);
}

/** A part of the page: called, it loads and hands out the part. `useChunk` (hooks.ts) draws with it. */
export interface Chunk<T> {
  (): Promise<T>;
  /** The part once it is there, for whoever draws and cannot wait; null before. */
  readonly loaded: T | null;
}

/** `load` as a function that starts it once and hands out the same promise until it fails: the next call after a failure loads again. */
export function chunk<T>(load: () => Promise<T>): Chunk<T> {
  let pending: Promise<T> | null = null;
  const part = Object.assign(
    () => {
      pending ??= load().then(
        (loaded) => (part.loaded = loaded),
        (error: unknown) => {
          pending = null;
          // Asked beside the failure, which goes on at once: a page that starts in German draws nothing until it knows (main.tsx).
          // page-build.ts is not imported here: it needs a document, and the hub's tests import this without one.
          void servedBuild().then((id) => {
            if (id) for (const hear of [...hearers]) hear(id);
          });
          throw error;
        },
      );
      return pending;
    },
    { loaded: null as T | null },
  );
  return part;
}

/** So long after the page asks for it a part loads that nobody has opened yet: what shows at once has come by then. */
const SOON_MS = 2000;

/**
 * Loads a part that the page needs only once somebody opens it, soon but after what shows at once, so that the first press
 * finds it there. One that does not come is asked for again when it is opened. The answer calls it off.
 */
export function loadSoon(part: Chunk<unknown>): () => void {
  const timer = setTimeout(() => void part().catch(() => {}), SOON_MS);
  return () => clearTimeout(timer);
}
