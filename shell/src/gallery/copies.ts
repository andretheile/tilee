// A tile's copy for others: a copy with made-up data in place of the person's, which their builder makes and which they
// offer to this server's gallery.

import { useAction } from '../action.ts';
import { language } from '../i18n/index.ts';
import { store } from '../parts/store.ts';
import { ask, askOnce, hear, whenSignedOut, type CopyStanding, type LibraryEntryFull, type PreparedOffer } from '../server/index.ts';
import type { ChatEvent } from '../shared/index.ts';
import { useSurroundings } from './surroundings.ts';

/** The copy as it is now, judged by the hub; 404 `not_prepared` when there is none. */
export const preparedCopy = (tile: string): Promise<PreparedOffer> => ask('GET /api/library/prepared/{tile}', { tile, query: { lang: language() } });

/** Where a tile of the person's stands in this server's gallery, without its copy (nothing is judged). */
export const copyStanding = (tile: string): Promise<CopyStanding> => ask('GET /api/library/standing/{tile}', { tile });

/** Offers the copy whose hash the page showed, with the consent of that version. */
export const offerCopy = (tile: string, shown: string, consent: string): Promise<LibraryEntryFull> => askOnce('POST /api/library', { query: {}, body: { widget: tile, consent, shown } });

/** Whether a tile changed after its copy was made, or, with no copy, after it was offered: the copy is outdated. */
export function copyOutdated(changedAt: string | null, preparedAt: string | null, offeredAt: string | null): boolean {
  const since = preparedAt ?? offeredAt;
  return changedAt !== null && since !== null && Date.parse(changedAt) > Date.parse(since);
}

/** The last run that the builder was asked for a tile's copy with, by the tile. */
const asks = store<Readonly<Record<string, { run: string; ended: boolean }>>>({});
whenSignedOut(() => asks.set({}));
hear<ChatEvent>('chat', (event) => {
  if (!('run' in event) || typeof event.run !== 'object' || event.run.status === 'queued' || event.run.status === 'running') return;
  const { id } = event.run;
  const asked = Object.entries(asks.get()).find(([, { run, ended }]) => run === id && !ended);
  if (asked) asks.set({ ...asks.get(), [asked[0]]: { run: id, ended: true } });
});

export interface CopyAsk {
  /** The builder was asked and has not ended. */
  working: boolean;
  /** The last run that was asked for ended, with a copy or without. */
  ended: boolean;
  /** Why the builder could not be asked. */
  error: string | null;
  /** Asks the builder for the copy, or for a change of it, in a message of the person's. */
  ask: (request: string) => void;
}

/** The builder's work on a tile's copy, as every part of the page that shows the copy sees it. */
export function useCopyAsk(tile: string): CopyAsk {
  const { startBuilder } = useSurroundings();
  const { busy, error, run } = useAction();
  const asked = asks.use()[tile];
  const start = async (request: string) => {
    const id = await startBuilder(request);
    if (id) asks.set({ ...asks.get(), [tile]: { run: id, ended: false } });
  };
  return {
    working: busy !== null || asked?.ended === false,
    ended: asked?.ended === true,
    error,
    ask: (request) => void run(() => start(request)),
  };
}
