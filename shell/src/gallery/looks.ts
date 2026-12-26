// The looks that somebody may take: those of the galleries that this server follows, and those that people share here.
// What the page asks the hub about them, and what follows from the answer.

import { useMemo } from 'react';
import { language, t, useLanguage } from '../i18n/index.ts';
import { useAnswer, type Answered } from '../parts/use-answer.ts';
import { HubError, RefusedError } from '../request.ts';
import { ask, askOnce, outcomeOf, type GalleryLook, type LookOnBoard, type LookProposalRequest, type ShareLookRequest, type TakeLookRequest } from '../server/index.ts';
import type { OwnLook, ThemeFile, TriggerOutcome } from '../shared/index.ts';
import { sentTheme, withLook, type OfferedLook } from '../theme-file.ts';
import { proposalError } from './idea-card.ts';
import { useLooksNews } from './news.ts';
import { useSurroundings, type Surroundings } from './surroundings.ts';

const galleryLooks = async (): Promise<GalleryLook[]> => (await ask('GET /api/gallery/looks', { query: { lang: language() } })).looks;

/** All of them: what people share first, the newest at the top, then those of the galleries. Which ones the board has goes with it, so they are asked for again when its looks are others. */
export function useLooks(): Answered<GalleryLook[]> {
  const { looks } = useSurroundings().board;
  const onBoard = useMemo(() => JSON.stringify(looks), [looks]);
  return useAnswer(galleryLooks, [useLanguage(), useLooksNews(), onBoard]);
}

/** Shares a look of the person's board with the people of this server, in the place of what they shared of it before. */
export const shareLook = (body: ShareLookRequest) => askOnce('POST /api/gallery/looks', { body });

/** Takes it back; those who took it keep theirs. */
export const withdrawLook = (id: string) => askOnce('DELETE /api/gallery/looks/{id}', { id });

/** Proposes a look that the person shares here for the gallery for everyone. */
export const proposeLook = (id: string, body: LookProposalRequest) => askOnce('POST /api/gallery/looks/{id}/proposal', { id, body });

/** Takes that back while it waits. */
export const withdrawLookProposal = (id: string) => askOnce('DELETE /api/gallery/looks/{id}/proposal', { id });

type Board = Pick<Surroundings, 'refreshBoard'>;

/** Puts a look among the person's own, in the version that they saw; with a `theme` the board wears it from now on. Rejects with the reason when it did not come. */
async function take({ refreshBoard }: Board, { id, version }: GalleryLook, body: Omit<TakeLookRequest, 'version'>): Promise<void> {
  const answer = await askOnce('POST /api/gallery/looks/{id}/take', { id, body: { version, ...body } });
  const outcome = (answer.outcome as TriggerOutcome | undefined) ?? (await outcomeOf(answer.trigger));
  if (!outcome?.ok) throw new RefusedError(outcome?.message || t('The look could not be put on your board. Try again.'), outcome?.message ? (outcome.messageSaid ?? null) : null);
  await refreshBoard();
}

/** The look as the page draws it, by its id until it has a name on the board. */
export const drawn = ({ id, look }: Pick<GalleryLook, 'id' | 'look'>): OwnLook => ({ ...look, name: id });

/** To be tried on the board, and taken by "Use this look". */
export const offered = (board: Board, look: GalleryLook): OfferedLook => ({ look: drawn(look), take: (theme) => take(board, look, { theme: sentTheme(theme) }) });

/**
 * Replaces a look of the board by the newer version of what it was taken from. A board that wears it does so on; its
 * theme changes only where the newer one is laid over another of Tilee's looks.
 */
export function renewLook(board: Board, look: GalleryLook, name: string, worn: ThemeFile | null): Promise<void> {
  const before = worn?.look === name ? worn : null;
  const theme = before && before.style !== look.look.base ? sentTheme(withLook(before, drawn(look))) : undefined;
  return take(board, look, { replaces: name, overwrite: true, ...(theme ? { theme } : {}) });
}

/** The look of the board that is this one as it is now: it is put on without being taken a second time. */
export const asItIs = ({ version, onBoard }: Pick<GalleryLook, 'version' | 'onBoard'>): LookOnBoard | null => onBoard.find((one) => one.version === version && !one.changed) ?? null;

/** Why a look did not come, or did not go to others, in the page's words. */
export function lookError(error: unknown): string {
  switch (error instanceof HubError ? error.code : '') {
    case 'changed':
      return t('There is a newer version of this look now. Look at it again.');
    case 'name_taken':
      return t('Your board has too many looks of this name. Remove one in the settings, under Look, then try again.');
    case 'too_many_entries':
      return t('You share as many looks here as an account may. Withdraw one first.');
    default:
      return proposalError(error);
  }
}
