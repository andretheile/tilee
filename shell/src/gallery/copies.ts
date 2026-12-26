// A tile's copy for others: a copy with made-up data in place of the person's, which their builder makes and which they
// offer to this server's gallery.

import { language } from '../i18n/index.ts';
import { ask, askOnce, type CopyStanding, type LibraryEntryFull, type PreparedOffer } from '../server/index.ts';
import { useBuilderAsk, type BuilderAsk } from './builder-asks.ts';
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

export interface CopyAsk extends Omit<BuilderAsk, 'begin'> {
  /** Asks the builder for the copy, or for a change of it, in a message of the person's. */
  ask: (request: string) => void;
}

/** The builder's work on a tile's copy, as every part of the page that shows the copy sees it. */
export function useCopyAsk(tile: string): CopyAsk {
  const { startBuilder } = useSurroundings();
  const { begin, ...asked } = useBuilderAsk(`offers/${tile}`);
  return { ...asked, ask: (request) => begin(() => startBuilder(request)) };
}
